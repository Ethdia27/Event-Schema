# Status

What exists in version 0.1.0, how it was tested, and what is missing. The project is new: nobody has used it in
production yet.

## What works

| Area                  | State                                              | Tested with                                                                                 |
| --------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Formats               | JSON Schema, Avro, Protobuf, AsyncAPI, CloudEvents | Fixtures, malformed input, hostile sizes                                                    |
| Compatibility         | 7 policies, 4 verdicts, explanations               | Thousands of random pairs against Ajv, avsc and protobufjs; fixed regression cases          |
| Registry              | Versions, approval, deprecation, deletion, search  | One contract suite for memory, embedded PostgreSQL and a PostgreSQL server                  |
| Validation            | Single, batch, stream, own rules                   | Unit tests, benchmarks                                                                      |
| Governance            | 11 kinds of policies                               | Unit tests, and through the registry                                                        |
| Services and graph    | Declared and observed use, traversal, findings     | Unit tests, 20,000 dependencies                                                             |
| Impact analysis       | Per service and field, with a migration plan       | Unit tests, and through the API                                                             |
| Code generation       | TypeScript, Zod, Python, Go, Java                  | Compiled and run with the real compilers and libraries                                      |
| REST API              | 70 operations, OpenAPI 3.1                         | Every response checked against its documented type; every operation tried with foreign keys |
| Dashboard             | Eight sections                                     | Driven in Chromium against the real API                                                     |
| CLI, SDK, Action      | Complete for the features above                    | As a program, against a real server                                                         |
| Kafka, RabbitMQ, NATS | Send, receive, report                              | Real brokers                                                                                |
| Pub/Sub               | Send, receive, report                              | Google's emulator, not the real service                                                     |
| EventBridge           | Send, receive, report                              | moto, an imitation of AWS, not AWS itself                                                   |
| Deployment            | Container image, compose file, backup              | Started, used, backed up and restored                                                       |

## What is missing

**Accounts.** People and services sign in with API keys. There are no passwords, no single sign-on and no
invitations by email. Members exist to own keys and approvals.

**Published artefacts.** Nothing is on npm or in a container registry yet. Build from the repository.

**Messaging.**

- The wire format of the Confluent Schema Registry (magic byte and schema id) is not read or written, and its REST
  API is not imitated. Existing Confluent serializers do not work with this registry.
- KafkaJS is the only Kafka client, and `eachBatch` is not covered.
- Deliveries are counted, not distinct messages, so retries raise the numbers.

**Compatibility.**

- JSON Schema cannot be compared in general. Changes under `not`, `if`/`then`/`else`, `patternProperties` or between two
  patterns are often answered with `unknown`.
- Structure only. [Compatible does not mean safe](../guide/behaviour.md).

**Formats.** References to other files are not followed. Bundle a schema before you register it. Protobuf imports work
only for the well-known types of Google.

**Dashboard.** Some lists on the governance page (schemas without an owner, deprecated and deleted ones) and the filter
by application in the graph look at the first 200 records only.

**Operations.**

- No metrics endpoint. Logs are structured, and there are health checks.
- No notifications by email, Slack or webhook, for example when something waits for approval.
- Usage and validation counts are kept for ever; nothing deletes old ones.
- One schema within the limits can occupy a process for one to three seconds.

## Before 1.0

Interfaces may still change. The changelog says what to do. The order planned: publish packages and image, sign-in for
people, notifications, Confluent wire format, metrics.
