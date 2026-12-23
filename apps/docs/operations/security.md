# Security

How the server protects what you store in it. To report a problem, see
[SECURITY.md](https://github.com/Ethdia27/Event-Schema/blob/main/SECURITY.md).

## Organisations are separate

Three things have to fail before one organisation can see something of another:

1. The API key decides the organisation. No request can name another one.
2. The code can only reach the database through a handle that belongs to one organisation, and every query
   filters by it.
3. PostgreSQL enforces the same with row-level security on **every** table, also for the owner of the tables.
   Foreign keys contain the organisation too.

Tests call every operation of the API with the keys of another organisation and look for traces in the answers.
Another test fails when a table is added without row-level security.

## Keys

- API keys are 256 random bits. Only a SHA-256 hash is stored, and the key is shown once.
- A key has a [role](../reference/roles.md), and may have an expiry date and an owner. It never has more rights
  than its owner. Removing the owner revokes it.
- Give services a key with the role `reporter`, pipelines `viewer` to check and `developer` to register.
- Logs leave out the headers that carry keys.

People also sign in to the dashboard with a key, which is kept for the browser tab only. There are no passwords
and no single sign-on.

## Untrusted input

- Request bodies, schemas and streams have [size limits](./performance.md#limits).
- Patterns in schemas and policies run on an engine with linear run time (RE2), so none can block the server.
  Look-around and backreferences are refused.
- Rules in policies are data. Nothing that users store is run as code.
- Schemas cannot make the server fetch something: references to other files or addresses are refused.
- Payloads that are sent for validation are neither stored nor logged.

## Records

Every change is in the audit log with the key, the time and the request id. The database refuses to change or
delete entries. The same goes for published versions.

## Your part

- Put TLS in front of the server.
- Use an [ordinary database role](./deployment.md#the-database-role).
- Hand over secrets as files with the `_FILE` variables if your platform can.
- Set `TRUSTED_PROXIES` to the exact number of proxies. A number that is too high lets clients pretend to have
  another address.
