# Running a server

One container image holds the REST API and the dashboard. It needs PostgreSQL 15 or later. Redis is optional.

## On one machine

With Docker, from a clone of the repository:

```bash
cp .env.example .env
```

Fill in the two passwords in `.env`, for example with `openssl rand -hex 24`. Then:

```bash
docker compose up --build --detach --wait
```

```bash
docker compose run --rm api node dist/admin.js create-organisation acme --name "Acme"
```

The last command prints the first API key, which has the role `admin`. It is shown once. Open
<http://localhost:8080> and sign in with it.

The server only accepts connections from the same machine until you change `EVENTSCHEMA_BIND`. Put a proxy that
terminates TLS in front first: API keys travel in a header. Then set `TRUSTED_PROXIES=1`, so that limits apply to
the real client address.

## Anywhere else

Build the image and run it on the platform of your choice.

```bash
docker build --tag eventschema .
```

| What            | Value                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------- |
| Settings        | [Environment variables](../reference/configuration.md). Only `DATABASE_URL` is required. |
| Port            | 8080                                                                                     |
| Liveness        | `GET /healthz`                                                                           |
| Readiness       | `GET /readyz`, which also asks the database, and answers 503 while the server shuts down |
| Database set-up | `node dist/admin.js migrate`, once before each upgrade                                   |
| Shutdown        | On SIGTERM, running requests finish first. Allow 20 seconds.                             |
| File system     | May be read-only. The process runs as the user `node` and needs no capabilities.         |

There is no Helm chart, and no image is published yet.

## The database role

**Do not connect as a superuser.** PostgreSQL does not apply row-level security to superusers, and this is the
second barrier between organisations. The server logs a warning if it happens. An ordinary role that owns the
database is right:

```sql
CREATE ROLE eventschema LOGIN PASSWORD '…';
CREATE DATABASE eventschema OWNER eventschema;
```

## Several processes

Run as many as you like behind a load balancer; they share nothing but the database. With `REDIS_URL` they also
share rate limits. Without it, each process counts for itself. If Redis fails, requests are not limited until it
is back, because a counter should not take the registry down.

Each process opens up to `DATABASE_POOL_SIZE` connections. A process uses one CPU core.

## Upgrading

1. Read the [changelog](https://github.com/Ethdia27/Event-Schema/blob/main/CHANGELOG.md) and make a [backup](./backup.md).
2. Stop the old version. Before version 1.0, a migration may not fit the old code.
3. Run `node dist/admin.js migrate`, and start the new version. With the compose file, `docker compose up --build
   --detach --wait` does all of this.

Validators in your services keep working in the meantime with the schemas that they have loaded.

## Lost keys

Whoever can reach the database can create a new key:

```bash
docker compose run --rm api node dist/admin.js create-key acme --name recovery
```
