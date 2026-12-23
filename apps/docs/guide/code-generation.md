# Generating code

Types for five languages come from the registered schema, whatever its format is.

```bash
eventschema generate typescript order.created --out src/events
```

| Language   | You get                                               | Needs            |
| ---------- | ----------------------------------------------------- | ---------------- |
| TypeScript | Interfaces and union types                            | nothing          |
| Zod        | Schemas that validate at run time, and inferred types | Zod 4            |
| Python     | Pydantic models                                       | Pydantic 2       |
| Go         | Structs with JSON tags                                | standard library |
| Java       | Records                                               | Jackson          |

Two things to know:

- The types describe the **JSON form** of an event, also for Avro and Protobuf. For their binary form, use
  `avro-tools`, `protoc` or `buf`.
- Languages cannot express everything that a schema says. The command prints a note about each rule that the
  generated types do not check.

The same schema always gives the same text, so generated files can be committed. In a pipeline, `--check` fails
if they are out of date:

```bash
eventschema generate typescript order.created --out src/events --check
```

The test suite compiles the output with the TypeScript compiler, Go and `javac`, runs it with Zod, Pydantic, Go and
Jackson on valid payloads, and checks for Zod and Pydantic that they refuse the invalid ones.
