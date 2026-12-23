# Messaging integrations

There are packages for Kafka, RabbitMQ, NATS, Amazon EventBridge and Google Cloud Pub/Sub. Each one is a thin layer
around the client library that you use already, and does the same four things:

1. **Before sending**, it validates the payload and encodes it the way its format wants: JSON, Avro or Protobuf.
2. It writes the event and the version into the **headers**, so that consumers know what they get.
3. **After receiving**, it finds the schema, decodes and validates.
4. It **reports usage** to the registry in the background: counts by event and version, never payloads.

None of them creates, changes or deletes topics, queues, rules or subscriptions, and none drops a message by
itself.

## The guard

All integrations share a `MessageGuard`:

```ts
import { MessageGuard } from '@eventschema/messaging';
import { EventSchemaClient } from '@eventschema/sdk';

const client = EventSchemaClient.fromEnvironment();
const guard = new MessageGuard({
  validator: client.validator(),
  usage: client.usage({ service: 'checkout', environment: 'production' }),
  producing: 'reject',
  consuming: 'warn',
  onIssue: ({ direction, event, kind, message }) => console.warn({ direction, event, kind, message }),
});
```

| Option           | Default  | Meaning                                                                                                                             |
| ---------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `producing`      | `reject` | `reject` throws an `InvalidEventError` instead of sending. `warn` sends and calls `onIssue`.                                        |
| `consuming`      | `warn`   | `warn` hands every message to the handler, with `isValid`. `reject` throws, so the retry and dead-letter rules of the broker apply. |
| `sources`        |          | Events by topic, queue or subject, for messages that do not name their event.                                                       |
| `identify`       |          | Your own way to recognise events. Comes first.                                                                                      |
| `readerVersions` |          | Versions that this service was built for. Newer ones that they cannot read are reported.                                            |
| `cloudEvents`    |          | Also write CloudEvents attributes into the headers.                                                                                 |

## How a message is recognised

In this order: `identify`, the headers `eventschema-event` and `eventschema-version`, CloudEvents attributes, a
CloudEvent in the body, and `sources`. Nothing is guessed from the payload. A message that nothing identifies
reaches the handler with `event: null`, and `onIssue` hears about it.

## If the registry is away

Schemas that were seen before keep working. For others, `producing: 'reject'` refuses to send, because the
payload cannot be checked. Load the schemas when the service starts, with `validator.preload()`.

## Register schemas at start

`registerSchemas` from `@eventschema/messaging` registers the schemas that a service ships with. Registering a
known schema changes nothing. Checking them in the pipeline is better, because a refusal then stops the
deployment instead of surprising the service.

## Limits

- Messages from the Confluent serializers begin with a magic byte and a schema id. These are not decoded.
- Each delivery is counted. A message that is tried three times counts three times.
