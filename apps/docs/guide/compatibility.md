# Compatibility

Producers and consumers are rarely deployed together, and events stay in topics for days or years. So old and
new versions of a schema meet. The compatibility engine tells what happens then.

## Two directions

| Direction    | Question                                                          | Matters when                            |
| ------------ | ----------------------------------------------------------------- | --------------------------------------- |
| **Backward** | Can consumers with the _new_ schema read data from the _old_ one? | Consumers are upgraded first, or replay |
| **Forward**  | Can consumers with the _old_ schema read data from the _new_ one? | Producers are upgraded first            |

A change can be fine in one direction and break the other. A new required field is the usual example: old
consumers ignore it, but new consumers miss it in old data.

## Verdicts

| Verdict        | Meaning                                                           | Satisfies a policy |
| -------------- | ----------------------------------------------------------------- | ------------------ |
| `compatible`   | The reader can read everything that the writer can send.          | yes                |
| `warning`      | Readable, but values may be lost, rounded or misread.             | yes                |
| `unknown`      | The engine cannot prove either answer.                            | no                 |
| `incompatible` | Some data that the writer can send is refused, or cannot be read. | no                 |

`unknown` is a real answer. JSON Schema can say things that cannot be compared in general, such as `not`,
`if`/`then` or two different regular expressions. If only those differ, the engine says so and leaves the
decision to a person.

## Policies

| Policy     | Checks                 | Upgrade first |
| ---------- | ---------------------- | ------------- |
| `BACKWARD` | backward (the default) | consumers     |
| `FORWARD`  | forward                | producers     |
| `FULL`     | both                   | either        |
| `NONE`     | nothing; reports only  | together      |

These compare with the latest version. Add `_TRANSITIVE` to compare with every version that is still
published or deprecated. That is what you want if events are kept for long, because consumers will meet all of
them.

Set the policy per event (`--policy`), per namespace, or for the organisation. Loosening the policy of an event
takes the role `maintainer`, because it lets breaking changes through.

## Rules depend on the format

Adding an optional field is always fine in Protobuf. In Avro it needs a default. In JSON Schema it depends on
whether the old schema allows additional properties. [Compatibility rules](../reference/compatibility-rules.md)
lists the verdicts for common changes in each format, produced by the engine itself.

Renames are recognised by Avro aliases and Protobuf numbers. Elsewhere, a removed and an added field with similar
names are pointed out as a possible rename, marked as a guess. The guess never changes a verdict.

## How the rules are checked

The test suite generates thousands of schema pairs with matching data and compares the verdicts with
independent libraries: Ajv for JSON Schema, avsc for Avro and protobufjs for Protobuf. It fails if the engine
says "compatible" and the library cannot read the data.

## Making a breaking change anyway

Impact analysis suggests an order. For changes that break both directions, this is the usual way:

1. Publish a version that has the new structure next to the old one.
2. Let producers fill both.
3. Move the consumers, and watch the usage reports until none reads the old structure.
4. Publish a version without the old structure.

If that does not work, publish a new event under another name and run both for a while.
