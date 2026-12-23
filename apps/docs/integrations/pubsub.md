# Google Cloud Pub/Sub

For `@google-cloud/pubsub`. The [guard](./index.md#the-guard) is set up as described there. The topic and the
subscription must exist.

<!-- import type { MessageGuard } from '@eventschema/messaging'; declare const guard: MessageGuard; -->

```ts
import { eventListener, publishEvent } from '@eventschema/pubsub';
import { PubSub } from '@google-cloud/pubsub';

const pubsub = new PubSub();
await publishEvent(pubsub.topic('orders'), guard, {
  event: 'order.created',
  payload: { order_id: 'A-1', total_cents: 1200 },
});

const subscription = pubsub.subscription('billing');
subscription.on(
  'message',
  eventListener(
    guard,
    async ({ event, payload, isValid }) => {
      if (isValid) console.log(event, payload);
    },
    { source: 'orders', onError: (error) => console.error(error) },
  ),
);
```

- Event and version travel as attributes of the message.
- Messages are acknowledged after the handler has finished. If it fails they are returned, and the retry and
  dead-letter settings of the subscription apply.
- `source` is the name to look up in `sources` of the guard, since a message does not say which topic it comes from.

This integration is tested against Google's emulator, and not against the real service.
