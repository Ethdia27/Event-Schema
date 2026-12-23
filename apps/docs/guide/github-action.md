# GitHub Action

The action runs `eventschema check` for pull requests. It marks problems at the lines of the schema files, and
writes a summary.

```yaml
name: Event schemas
on: pull_request

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: Ethdia27/Event-Schema@main
```

Replace `main` with the full id of a commit, so that nothing changes without you noticing.

## With a registry in the repository

Nothing else is needed. The action compares with the registry file **of the target branch**, so a pull request
cannot approve its own breaking change by registering it.

## With a server

```yaml
- uses: Ethdia27/Event-Schema@main
  with:
    registry: https://schemas.example.com
    api-key: ${{ secrets.EVENTSCHEMA_API_KEY }}
```

A key with the role `viewer` is enough, because checking stores nothing. Pull requests from forks do not get
secrets, so the check fails for them.

Register after the merge, in a workflow for the main branch, with a key that has the role `developer`:

```bash
eventschema register
```

## Inputs and outputs

| Input               | Default                      | Meaning                                                     |
| ------------------- | ---------------------------- | ----------------------------------------------------------- |
| `files`             | those in the configuration   | Schema files, one per line                                  |
| `working-directory` | `.`                          | Folder with `eventschema.config.json`                       |
| `registry`          | the one in the configuration | Registry file or address of a server                        |
| `api-key`           |                              | API key for a server                                        |
| `base`              | target of the pull request   | Git revision whose registry file is used for the comparison |
| `strict`            | `false`                      | Also fail when a change would need approval                 |

The output `passed` is `true` or `false`.
