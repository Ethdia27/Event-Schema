# Performance and limits

Measured on a virtual machine with 4 cores (Intel Xeon, 2.1 GHz), Node.js 22 and PostgreSQL 16, everything on the same
machine. Your numbers will differ; run `pnpm bench` to get them.

## The engines alone

No network and no database. One core.

| Work                                                    | Median  |
| ------------------------------------------------------- | ------- |
| Read a JSON Schema with 20 fields                       | 0.17 ms |
| Read a JSON Schema with 10,000 fields                   | 150 ms  |
| Compare two versions with 20 fields                     | 0.04 ms |
| Compare two versions with 10,000 fields                 | 30 ms   |
| Check against 100 versions, `FULL_TRANSITIVE`           | 36 ms   |
| Impact on 10 consumers                                  | 0.2 ms  |
| Impact on 1,000 consumers                               | 2.7 ms  |
| Build a graph of 1,000 services and 20,000 dependencies | 9 ms    |
| Find everything downstream of an event in it            | 0.2 ms  |

| Validation with the SDK, 20 fields | Payloads per second |
| ---------------------------------- | ------------------- |
| JSON                               | 500,000             |
| Avro, from bytes                   | 310,000             |
| Protobuf, from bytes               | 210,000             |
| JSON with 200 fields               | 45,000              |

## With the database

2,000 schemas, 100 services and 2,000 dependencies. One request at a time, without HTTP.

| Work                         | Median |
| ---------------------------- | ------ |
| Read a schema                | 0.6 ms |
| Search by text               | 2 ms   |
| Register a schema or version | 10 ms  |
| Report usage of 20 events    | 19 ms  |
| Analyse an impact            | 61 ms  |
| One page of the graph        | 60 ms  |

## The REST API

One process, 32 requests at a time.

| Work                                | Per second      |
| ----------------------------------- | --------------- |
| Read a schema                       | 940             |
| Validate one payload per request    | 1,900           |
| Validate 1,000 payloads per request | 59,000 payloads |

For anything that runs per message, validate with the SDK inside your service.

## Limits

| What                                                   | Limit                                  |
| ------------------------------------------------------ | -------------------------------------- |
| Source of a schema                                     | 1 MiB, 128 levels, 50,000 nodes        |
| Options in one `anyOf`, `oneOf`, `allOf` or Avro union | 500                                    |
| Different references and patterns in one JSON Schema   | 2,500                                  |
| Fields in one Protobuf message                         | 2,500                                  |
| Work for one comparison                                | 2,000,000 steps, then it is refused    |
| Request body                                           | 2 MiB (`BODY_LIMIT_BYTES`)             |
| One line of a stream                                   | 1 MiB                                  |
| Hourly history in one answer                           | 10,000 rows; use the daily sums beyond |

Somebody with the right to register can still write a schema within these limits that keeps one process busy for one
to three seconds. If you host organisations that do not trust each other, run several processes.
