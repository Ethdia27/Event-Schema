# Command-line tool

`eventschema` works with a registry file in your repository, or with a server. [Commands](../reference/commands.md)
lists every option.

## Configuration

`eventschema init` writes `eventschema.config.json`. The tool looks for it in the current folder and those above.

```json
{
  "registry": "./eventschema.registry.json",
  "schemas": [
    "schemas/*.json",
    { "files": "schemas/payments/*.avsc", "namespace": "payments", "owner": "payments", "tags": ["core"] },
    {
      "files": "proto/orders.proto",
      "namespace": "commerce",
      "messages": { "OrderCreated": "order.created", "OrderCancelled": "order.cancelled" }
    }
  ]
}
```

| Setting    | Meaning                                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registry` | Path of a registry file, or the address of a server.                                                                                                                                      |
| `schemas`  | What `register` and `check` use when no files are given: paths, patterns, or objects with `files`, `namespace`, `event`, `messages`, `format`, `owner`, `tags` and `compatibilityPolicy`. |

| Variable              | Meaning                                                                             |
| --------------------- | ----------------------------------------------------------------------------------- |
| `EVENTSCHEMA_URL`     | Server to use instead of the registry in the configuration.                         |
| `EVENTSCHEMA_API_KEY` | API key for the server. It has no option, because options show up in process lists. |

## A registry in a file

Commit the registry file next to the schemas. Changes to contracts are then part of the pull request that makes
them. Two branches that both register something get a merge conflict in this file: take the version of the main
branch and run `eventschema register` again.

The file is for one writer at a time. Move to a server when several repositories share events.

## In scripts

Add `--json` for output that programs can read.

| Exit code | Meaning                                   |
| --------- | ----------------------------------------- |
| 0         | Success                                   |
| 1         | A check failed, or a payload is not valid |
| 2         | Wrong use, for example an unknown option  |
| 3         | The registry is not available             |
