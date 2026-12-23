# Validating events

Validation answers whether a payload matches the schema version that it claims to use.

| Where                       | How                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| In a producer or consumer   | The [SDK](./sdk.md) or a [messaging integration](../integrations/index.md). Schemas are cached, so there is no request per message. |
| In a pipeline or a terminal | `eventschema validate events.ndjson --event order.created`                                                                          |
| From another language       | `POST /v1/schemas/{id}/validate`, or `/v1/validate/stream` for many payloads                                                        |

## Results

| Outcome                   | Meaning                                                                 |
| ------------------------- | ----------------------------------------------------------------------- |
| `valid`                   | The payload matches.                                                    |
| `invalid_payload`         | It does not match, or breaks a payload rule. `errors` lists the fields. |
| `unknown_schema`          | No such event is registered, or not in this version.                    |
| `deprecated_schema`       | The version is deprecated, and `onDeprecated` is `reject`.              |
| `unsupported_format`      | This process has no adapter for the format of the schema.               |
| `compatibility_violation` | The payload has a version that your `readerVersion` cannot read.        |

## Strictness

| Level      | Effect                                                                          |
| ---------- | ------------------------------------------------------------------------------- |
| `lenient`  | Formats such as `date-time` and `email` are not checked.                        |
| `standard` | The payload must satisfy the schema. This is the default.                       |
| `strict`   | Fields that the schema does not describe are errors, even if it tolerates them. |

## Your own rules

Some rules do not fit into a schema. Write them as data, so that they can be stored and run anywhere, or as a
function:

<!-- import type { EventSchemaClient } from '@eventschema/sdk'; declare const client: EventSchemaClient; -->

```ts
const validator = client.validator({
  rules: [
    {
      id: 'refund-needs-reason',
      events: ['commerce/order.*'],
      message: 'A refund needs a reason.',
      path: 'reason',
      expression: {
        if: { path: 'type', op: 'eq', value: 'refund' },
        then: { path: 'reason', op: 'notEmpty' },
      },
    },
    {
      id: 'total-is-sum',
      events: ['commerce/order.created'],
      validate(payload) {
        const { lines, total } = payload as { lines: { cents: number }[]; total: number };
        const sum = lines.reduce((cents, line) => cents + line.cents, 0);
        return sum === total ? [] : [{ path: 'total', message: `Expected ${sum}, the sum of the lines.` }];
      },
    },
  ],
});
```

## CloudEvents

CloudEvents work without being required. `eventschema validate` recognises them and validates `data` against the
event named in `type`; `--raw` turns that off. The [messaging integrations](../integrations/index.md) read
CloudEvents attributes from headers and can write them.
