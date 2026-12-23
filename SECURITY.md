# Security policy

## Reporting a problem

Please do not open an issue. Use **Report a vulnerability** on the
[Security page](https://github.com/Ethdia27/Event-Schema/security) of this repository, which reaches the maintainers
privately.

Tell us what an attacker can do and how to reproduce it. Leave out real keys and other people's data. We try to
answer within a week, agree on a date for publication with you, and name you in the advisory if you want.

## Supported versions

Before version 1.0, only the latest release gets fixes.

## What counts

Above all: anything that shows one organisation something of another, gets around roles or approval, changes a
published version or the audit log, or lets a schema or payload run code, read files, or block the server.

Known limits are in the documentation and need no report: one schema within the limits can keep a process busy for
[one to three seconds](./apps/docs/operations/performance.md#limits), and requests are
[not limited while Redis is down](./apps/docs/operations/deployment.md#several-processes).

[How the server protects data](./apps/docs/operations/security.md) describes the design.
