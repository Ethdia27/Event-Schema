# Contributing

Thank you for helping. Questions, bug reports and ideas are welcome as issues. For larger changes, open an issue
first, so that nobody works for nothing.

## Set-up

You need Node.js 22 or later, pnpm 10 and Docker.

```bash
pnpm install && pnpm build
```

```bash
pnpm services:up
```

```bash
pnpm test:all
```

`pnpm services:up` starts PostgreSQL, Redis and all message brokers on ports that nothing else uses.
`pnpm services:down` removes them. `pnpm test` works without them, and skips what it cannot run.

Tests of generated code also skip themselves without Go, a JDK with Jackson, or Python with Pydantic. CI has all of them,
and fails if anything is skipped there. `scripts/download-jackson.sh <folder>` fetches Jackson; set `JACKSON_JARS` to that
folder.

## Before you open a pull request

| Command              | Checks                                                           |
| -------------------- | ---------------------------------------------------------------- |
| `pnpm lint`          | Style. `pnpm format` repairs it.                                 |
| `pnpm typecheck`     | Types of packages, tests and dashboard                           |
| `pnpm test:all`      | Everything                                                       |
| `pnpm docs:check`    | References, links and examples. `pnpm docs:generate` updates the references. |
| `pnpm licences`      | That all dependencies have a permissive licence                  |

## Where things are

| Folder                  | Contents                                                  |
| ----------------------- | --------------------------------------------------------- |
| `packages/`             | Engines, registry, storage, SDK and command line          |
| `packages/integrations/` | Messaging                                                |
| `apps/`                 | REST API, dashboard and documentation                     |
| `examples/`             | A web shop in four formats                                |
| `tests/`                | Benchmarks and what several test suites share             |

The [architecture](./apps/docs/architecture/overview.md) explains how they fit together. Dependencies only point
downwards: an engine never imports the registry, the API or a client of a broker.

## Rules that matter here

- **Never answer "compatible" without proof.** If a rule cannot decide, it returns `unknown`. A new rule needs a case in
  the regression tests, and must survive the comparison with the reference library:

  ```bash
  DIFFERENTIAL_PAIRS=20000 npx vitest run packages/compatibility
  ```

- **Every table has `org_id` and row-level security.** A test fails otherwise.
- **Do not claim more than the evidence shows.** Declared and observed use stay apart, in data and in words.
- **Integrations are tested with a real broker**, or the documentation says what they were tested with.
- A bug fix comes with a test that fails without it.

## Changes to the database

Change `packages/storage-postgres/src/tables.ts`, then run `pnpm --filter @eventschema/storage-postgres generate`, and
read the SQL. Generated migrations know nothing about existing rows or row-level security. Add a test that upgrades a
database with data if rows change.

By contributing you agree that your work is published under the [MIT licence](./LICENSE). Please keep to the
[code of conduct](./CODE_OF_CONDUCT.md).
