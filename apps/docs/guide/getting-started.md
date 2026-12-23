# Getting started

EventSchema keeps the contracts of your events: which fields an event has, who sends it, who reads it, and
which changes are safe to make. You can use it in two ways.

- **As a file in your repository.** The command-line tool keeps the registry in one JSON file that you commit.
  Nothing runs anywhere. This suits one team or one repository.
- **As a server.** Services, pipelines and people share one registry through a REST API and a dashboard. This
  is what you want once several teams exchange events.

Both use the same engines and give the same answers.

## Install

The packages are not on npm yet, so build them from the repository. You need Node.js 22 or later and pnpm 10.

```bash
git clone https://github.com/Ethdia27/Event-Schema.git
```

```bash
cd Event-Schema && pnpm install && pnpm build:packages
```

```bash
alias eventschema="node $PWD/packages/cli/dist/bin.js"
```

## Register a first event

In the repository that holds your schemas:

```bash
eventschema init
```

Save this as `schemas/order.created.json`:

```json
{
  "type": "object",
  "properties": {
    "order_id": { "type": "string" },
    "total_cents": { "type": "integer" }
  },
  "required": ["order_id", "total_cents"]
}
```

```bash
eventschema register schemas/order.created.json --owner checkout
```

```text
✓ Registered order.created v1
```

The name of the event comes from the file name. Now say who uses it:

```bash
eventschema declare checkout --produces order.created --environment production
```

```bash
eventschema declare billing --consumes order.created@1 --environment production
```

## Try a breaking change

Change the type of `total_cents` to `string` and ask what would happen:

```bash
eventschema check schemas/order.created.json
```

```text
✗ order.created v2 would be rejected
✗ Not compatible with version 1 under BACKWARD: 1 breaking change.
  Policy BACKWARD, compared with v1

  CRITICAL  total_cents  Type changed from integer to string
    backward incompatible, forward incompatible
    New consumers reading existing data: The reader expects string, but the writer sends integer.
    Existing consumers reading new data: The reader expects integer, but the writer sends string.
    → Add a new field with the new type and deprecate the old one.
```

The command ends with exit code 1, so a pipeline stops here. To see whom it would hit:

```bash
eventschema impact order.created --file schemas/order.created.json
```

```text
✗ order.created (proposed): breaking, severity critical
  The proposed schema breaks 1 of 1 known consumer.

  SERVICE   ROLE      ENVIRONMENT  USES  EVIDENCE  RESULT
  billing   consumer  production   v1    declared  breaks
  checkout  producer  production   v1    declared  unknown
```

Undo that change, add an optional field `currency` instead, and register it. That is version 2.

```bash
eventschema register schemas/order.created.json --changelog "Add currency"
```

## Next steps

- Check every pull request with the [GitHub Action](./github-action.md).
- Read what the [verdicts](./compatibility.md) mean, and [what they do not](./behaviour.md).
- [Generate types](./code-generation.md) for TypeScript, Python, Go and Java.
- [Run a server](../operations/deployment.md) and connect your services with the [SDK](./sdk.md).
