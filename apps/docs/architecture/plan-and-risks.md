# Delivery plan and risks

This is the plan written before implementation started. [Status](./status.md) records what was
actually delivered.

## Starting point

The repository contained a one-line `README.md` and no code, so there was no existing functionality to
preserve.

## Phases

| Phase | Scope                                                           | Exit criterion                                      |
| ----- | --------------------------------------------------------------- | --------------------------------------------------- |
| 1     | Monorepo, universal model, JSON Schema adapter, database schema | Round-trip and malformed-input tests pass           |
| 2     | Registry use cases, immutable versions, namespaces, search      | One contract suite passes on every store            |
| 3     | Differ, dialects, policies, explanations                        | Differential tests against reference libraries pass |
| 4     | Payload, batch and stream validation; TypeScript SDK            | Field-level errors; benchmark recorded              |
| 5     | Services, declared and observed dependencies, graph             | Every question in the brief has a tested query      |
| 6     | Impact analysis and migration planning                          | Report covers unknown and stale consumers           |
| 7     | CLI, REST API, GitHub Action, code generation                   | Generated code compiles with real compilers         |
| 8     | Kafka, RabbitMQ, then NATS, EventBridge and Pub/Sub             | Tested against a real broker where one can be run   |
| 9     | Dashboard                                                       | Driven in a browser against the real API            |
| 10    | Hardening, documentation, deployment                            | Clean clone builds, tests and starts                |

## Risks

| Risk                                                | Why it matters                                               | Mitigation                                                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| A false "compatible" verdict                        | A breaking change reaches production with our approval       | Rules are directional and per dialect; unknown is a first-class verdict; differential tests against reference implementations |
| JSON Schema is too expressive to compare in general | Containment of arbitrary schemas is intractable              | Model a precise subset; keep the rest opaque and answer _unknown_ when it changes                                             |
| Users read "compatible" as "safe"                   | Compatibility says nothing about meaning or behaviour        | Every impact report carries the caveat; the overall status never uses the word "safe"                                         |
| Regular expressions supplied by tenants             | A crafted `pattern` can block the event loop of a shared API | The API compiles patterns with a linear-time engine (RE2) and rejects patterns it cannot express                              |
| Cross-tenant leakage                                | Private schemas are confidential                             | Scoped store handles, row-level security, composite foreign keys, isolation tests                                             |
| Recursive or very large schemas                     | Stack overflow, exponential path expansion                   | Cycle-aware traversal, memoised definitions, limits on size and depth                                                         |
| Telemetry mistaken for truth                        | "No consumers" may only mean "nobody reported"               | Evidence levels are kept separate; wording says "no registered consumers"                                                     |
| Broker clients leaking into the core                | Heavy dependencies for users who only want validation        | Integrations are separate packages with the client as a peer dependency                                                       |
