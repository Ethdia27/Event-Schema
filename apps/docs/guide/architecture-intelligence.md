# Services, dependencies and impact

## Declared and observed

EventSchema knows about producers and consumers from two sources, and keeps them apart:

| Evidence   | Source                                                         | Tells you                         |
| ---------- | -------------------------------------------------------------- | --------------------------------- |
| `declared` | Somebody wrote it down, with the CLI, the API or the dashboard | What is meant to happen           |
| `observed` | The service reported messages that it sent or received         | What happened, when, how much     |
| `both`     | Both of the above                                              | The statement matches the traffic |

A service is only called a consumer if one of the two exists. If nothing is known, the answer is "no known
consumers". That is not the same as "nobody uses it".

Declare in a pipeline or by hand:

```bash
eventschema declare billing --consumes order.created@2 --environment production --owner finance
```

Observe with the [SDK](./sdk.md#report-usage) or a [messaging integration](../integrations/index.md). Reports
contain names, versions and counts, and never payloads. A dependency that has not been seen for a week is marked
as stale; the period is a setting.

## The graph

The graph of services and events answers these questions, in the dashboard, with `eventschema graph` and
`eventschema insights`, and through the API:

- Which services consume this event, and which produce it?
- Which events does this service depend on?
- What lies downstream of this event, through further events?
- Which events have no consumers, or no producers?
- Which services are behind the current version, and which still use a deprecated one?
- Where do events run in circles?

## Impact analysis

```bash
eventschema impact order.created --file schemas/order.created.json
```

Impact analysis compares a proposed schema with the versions that each known service uses. It does not only
compare with the latest one. Each service gets one of these results:

| Result                    | Meaning                                                                       |
| ------------------------- | ----------------------------------------------------------------------------- |
| `breaks`                  | The service cannot read the new data, or its data cannot be read any more.    |
| `at_risk`                 | Readable, but values may be lost or misread.                                  |
| `unknown`                 | Its version is not known, or compatibility cannot be proven.                  |
| `structurally_compatible` | No structural problem was found. See [what that leaves open](./behaviour.md). |

The report also names the fields that cause trouble, services further downstream, and a plan for the migration
with the order in which to upgrade.
