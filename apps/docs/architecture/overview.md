# Architecture

EventSchema is a set of small, pure engines with thin delivery layers on top. The engines have no
knowledge of HTTP, databases or message brokers, so they can be embedded in a build script, a CLI or
a consumer process without running the hosted platform.

## Layers

```text
 delivery     apps/api (Fastify)      packages/cli       packages/sdk      apps/dashboard
                    │                     │  │                │                 │
                    │                     │  └── remote ──────┤ (HTTP)          │ (HTTP)
                    ▼                     ▼ local             ▼                 ▼
 application  packages/registry ◄─────────┘             REST API /v1 ◄──────────┘
              (use cases, workflows, RegistryStore port)
                    │
      ┌─────────────┼──────────────┬──────────────────┬────────────────┐
      ▼             ▼              ▼                  ▼                ▼
 engines   compatibility   governance          impact-analysis       graph
              │                                       │
              │                 validation ◄──────────┤          codegen
              ▼                     ▼                 ▼             ▼
 formats   packages/schema-engine  (JSON Schema · Avro · Protobuf · AsyncAPI · CloudEvents)
                    │
                    ▼
 foundation   packages/core   (universal model, canonical JSON, errors, expressions, metadata)

 storage      packages/storage-postgres implements RegistryStore; packages/registry ships
              in-memory and file stores.
 messaging    packages/integrations/{messaging,kafka,rabbitmq,nats,eventbridge,pubsub}
```

Dependencies only point downwards. `core` depends on nothing. The engines depend on `core` and, where
they need to parse, on `schema-engine`. Nothing in the engine row depends on the registry, the API or a
messaging client.

## Universal schema model

Every format adapter converts its source into a `UniversalSchema` (`packages/core/src/model.ts`). It is
a tree of nodes (`object`, `array`, `map`, `union`, `enum`, `ref` and scalars) plus named definitions.
Three design choices matter:

1. **Native types are preserved.** A node carries both a universal kind (`integer`) and its native type
   (`sint32`, `long`). Generic tooling uses the kind; the compatibility dialects use the native type.
2. **Nothing is dropped silently.** Information that has no universal equivalent is kept in
   `extensions`, and JSON Schema keywords the model cannot reason about (`if`/`then`, `not`, …) are kept
   in `opaque`. When an opaque keyword changes, the compatibility engine answers _unknown_. It does not
   guess.
3. **A schema names its dialect.** `dialect` says which rule set decides compatibility. An AsyncAPI
   document carrying an Avro payload is judged by Avro rules, not JSON Schema rules.

## Compatibility engine

The engine has a format-neutral differ and one _dialect_ per rule set. The differ walks two versions
and finds what changed. For each change it asks the dialect the same question twice, with the roles
swapped:

| Direction | Reader (consumer) | Writer (producer) |
| --------- | ----------------- | ----------------- |
| Backward  | new schema        | old schema        |
| Forward   | old schema        | new schema        |

A dialect therefore only answers directional questions such as "the reader has a field the writer does
not send; can it still read?". JSON Schema answers "yes, if it is optional". Avro answers "yes, if it
has a default". Protobuf answers "yes, unless it is a proto2 `required` field".

A ruling is one of `compatible`, `warning` (readable but lossy or risky), `unknown` (cannot be proven)
or `incompatible`. `unknown` never satisfies a policy.

Rulings are checked in the test suite against independent implementations: Ajv for JSON Schema, avsc's
schema resolution for Avro and protobufjs's wire codec for Protobuf. Property-based tests generate
schema pairs, and fail if the engine says "compatible" for a pair the reference library cannot read.

## Evidence

A dependency has an evidence level: `declared` (someone registered it), `observed` (telemetry reported
it) or `both`. The levels are stored separately and never merged into one flag. EventSchema reports a
service as a consumer only when at least one of the two exists.

## Tenancy

Every row carries `org_id`, except the organisations themselves. Isolation is enforced twice: the store only
accepts an organisation-scoped handle, and PostgreSQL row-level security rejects rows from any other
organisation even if a query forgets its filter. Foreign keys include `org_id`, so a row cannot point at another
tenant's data. A person who belongs to two organisations has two records, which know nothing of each other.

## Extension points

| To add…                  | Implement…             | Register with…                           |
| ------------------------ | ---------------------- | ---------------------------------------- |
| A schema format          | `FormatAdapter`        | `FormatRegistry.register`                |
| Compatibility rules      | `CompatibilityDialect` | `CompatibilityEngine.registerDialect`    |
| A governance policy type | `PolicyType`           | `GovernanceEngine.registerPolicyType`    |
| A language for types     | `CodegenTarget`        | `CodeGenerator.register`                 |
| A storage backend        | `RegistryStore`        | passed to `new Registry()`               |
| A messaging system       | your own function      | calls `MessageGuard.encode` and `handle` |

No central file has to be edited for any of these. [Using the engines](../guide/embedding.md#extend-it) has an
example. New stores can run the contract suite in `tests/support/store-contract.ts`.
