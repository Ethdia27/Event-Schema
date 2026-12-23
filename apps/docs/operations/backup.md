# Backup and recovery

Everything is in PostgreSQL. Redis holds only counters for rate limits and needs no backup.

A backup contains your schemas, names and email addresses of members, and the audit log. API keys are in it only
as hashes, so nobody can sign in with what they find there. Protect it like the database.

## Make a backup

```bash
docker compose exec -T postgres pg_dump --username postgres --format custom eventschema > eventschema.dump
```

Use a superuser, as here. With the ordinary role, `pg_dump` stops with an error, because row-level security applies to
it.

If you cannot afford to lose a day, use continuous archiving, or a managed database that offers recovery to a point in
time.

## Restore into an empty server

These steps replace everything. Move the old volume out of the way first if there is still something in it.

```bash
docker compose up --detach --wait postgres
```

This creates the role and an empty database. Load the backup before the API starts, because that would create the
tables:

```bash
docker compose exec -T postgres pg_restore --username postgres --dbname eventschema --exit-on-error < eventschema.dump
```

```bash
docker compose up --detach --wait
```

The last command also migrates a backup from an older version. Existing API keys work again.

## Practise it

A backup that nobody has restored is a hope. Once in a while, restore into another project on the same machine, and
sign in to it:

```bash
docker compose --project-name rehearsal up --detach --wait postgres
```

Set another `EVENTSCHEMA_PORT` for it, and remove it afterwards with
`docker compose --project-name rehearsal down --volumes`.

## A registry in a file

The registry file of the command-line tool is in Git, and so is its history.
