# Amazon EventBridge

For the AWS SDK version 3. The [guard](./index.md#the-guard) is set up as described there.

<!-- import type { MessageGuard } from '@eventschema/messaging'; declare const guard: MessageGuard; -->

```ts
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { bridgeHandler, putEvents } from '@eventschema/eventbridge';

const aws = new EventBridgeClient({});
await putEvents((input) => aws.send(new PutEventsCommand(input)), guard, [
  {
    source: 'com.example.checkout',
    eventBusName: 'commerce',
    event: 'order.created',
    payload: { order_id: 'A-1', total_cents: 1200 },
  },
]);

export const handler = bridgeHandler(guard, async ({ event, version, payload, isValid }) => {
  if (isValid) console.log(event, version, payload);
});
```

- EventBridge has no headers. By default, `detail` is therefore `{ "metadata": { "event", "version" }, "data": … }`.
  With `{ envelope: 'plain' }`, it is the payload alone, and consumers validate against the latest version.
- EventBridge may accept some events of a batch and refuse others. `putEvents` then throws a
  `PartialFailureError`. Send only those in `failed` again.
- EventBridge carries JSON only, whatever the format of the schema is.
- In a Lambda function, wait for `flush()` of the usage reporter before the handler returns. The process may be
  frozen afterwards.

This integration is tested against [moto](https://docs.getmoto.org), which imitates EventBridge, and not against AWS.
