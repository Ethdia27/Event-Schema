# Example: a web shop

The events of a shop in five namespaces, written in JSON Schema, Avro, Protobuf and YAML.

## Without a server

The registry is `eventschema.registry.json` in this folder. From here, after `pnpm build:packages`:

```bash
alias eventschema="node $PWD/../../packages/cli/dist/bin.js"
```

```bash
eventschema list
```

Make a breaking change, for example a new required field in `schemas/commerce/order.created.json`, and see what the check
says:

```bash
eventschema check
```

## With a server

`seed.mjs` fills an **empty** organisation with more: schemas that changed over time, services that use them, policies, a
version that waits for approval, and four weeks of traffic. The traffic is made up. It needs a key with the role
`admin`.

```bash
EVENTSCHEMA_URL=http://localhost:8080 EVENTSCHEMA_API_KEY=… node seed.mjs
```
