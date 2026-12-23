# Governance

Policies are rules for everything that enters the registry. They are data, so changing one needs no
deployment.

```bash
eventschema policy set owners require_owner --description "Somebody has to answer for every event."
```

```bash
eventschema policy set names naming_convention --config '{"target": "event", "style": "dot.case"}'
```

[Governance policies](../reference/policies.md) lists all kinds with example settings.

## Enforcement

| Level              | Effect of a violation                                         |
| ------------------ | ------------------------------------------------------------- |
| `block`            | The change is refused.                                        |
| `require_approval` | The version waits for a [review](./registry.md#approval).     |
| `warn`             | The change goes through, and the answer contains the warning. |
| `off`              | The policy is kept but not used.                              |

Limit a policy to some namespaces with `--namespaces`. Start with `warn` when you introduce a rule for events
that exist already: policies are checked when something changes, and do not touch what is registered.

## Breaking changes with a review

By default a version that violates the compatibility policy is refused. With this policy it waits for approval
instead:

```bash
eventschema policy set breaking breaking_changes --enforcement require_approval
```

## Rules of your own

The kind `custom` takes an expression over the schema record, the version, its fields and the result of the
compatibility check. This one demands the strictest policy for events with the tag `core`:

```json
{
  "message": "Core events must use FULL_TRANSITIVE compatibility.",
  "expression": {
    "any": [
      { "not": { "path": "schema.tags", "op": "contains", "value": "core" } },
      { "path": "schema.compatibilityPolicy", "op": "eq", "value": "FULL_TRANSITIVE" }
    ]
  }
}
```

Expressions combine `all`, `any`, `not`, `if`/`then`/`else` and `each`/`satisfies` with comparisons such as `eq`,
`in`, `gt`, `matches`, `exists` or `minLength`. They cannot run code. On the server, patterns run on an engine
with linear run time, so a bad one cannot block it.
