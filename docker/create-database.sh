#!/bin/sh
# Runs once, when the PostgreSQL volume is empty. The application gets a role of its own: row-level
# security, which keeps organisations apart, does not apply to superusers.
set -eu
psql --set ON_ERROR_STOP=1 --set password="$EVENTSCHEMA_DB_PASSWORD" \
  --username "$POSTGRES_USER" --dbname postgres <<'SQL'
CREATE ROLE eventschema LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'password';
CREATE DATABASE eventschema OWNER eventschema;
REVOKE CONNECT ON DATABASE eventschema FROM PUBLIC;
SQL
