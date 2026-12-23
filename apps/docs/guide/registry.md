# Events, schemas and versions

## Names

An event is named `namespace/name`, for example `commerce/order.created`. Without a namespace it belongs to
`default`. The short form `order.created` works wherever only one namespace has an event with that name;
otherwise the registry answers `AMBIGUOUS_EVENT` instead of picking one.

## Formats

| Format        | Notes                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `json-schema` | Drafts 2020-12, 2019-09, 07 and 06. References inside the document.                              |
| `avro`        | Records with all types, aliases, defaults and logical types.                                     |
| `protobuf`    | proto2, proto3 and editions. If the file has several messages, say which one is the event.       |
| `asyncapi`    | Versions 2 and 3. Takes the payload of one message; Avro and Protobuf payloads keep their rules. |
| `cloudevents` | A CloudEvents envelope with a schema for `data`.                                                 |

The format is recognised from the text. An event keeps its format for good.

Every format has its own parser, its own payload validator and its own compatibility rules. The
[architecture](../architecture/overview.md#universal-schema-model) describes the model they share.

## Versions

- Versions count up from 1, and a published version never changes. The database refuses it too.
- Registering the same content again returns the existing version, so a pipeline can register on every run.
- A new version must satisfy the [compatibility policy](./compatibility.md#policies) of the event and the
  [governance policies](./governance.md) of the organisation. If not, nothing is stored except a record of the
  refused check.

| State              | Meaning                                                                |
| ------------------ | ---------------------------------------------------------------------- |
| `pending_approval` | A policy asks for a review. Clients do not get this version.           |
| `published`        | In use.                                                                |
| `deprecated`       | Still works, with a warning. May name a sunset date and a replacement. |
| `rejected`         | A reviewer said no.                                                    |

## Approval

When a policy has the enforcement `require_approval`, the version waits until somebody with the role
`maintainer` approves it. By default, people cannot approve their own versions. If a newer version
was published in the meantime, the approval is refused, because the checks no longer apply: reject the version and
submit it again.

## Deprecating and deleting

Deprecate first; delete later:

1. Deprecate the event or a version, with a reason and a date. Consumers see a warning when they validate.
2. The registry refuses to delete an event that services have declared, or have used recently.
3. A deleted event can be restored for 30 days. After that an admin may purge it.

The three rules are settings of the organisation.

## Who may do what

Each API key has a [role](../reference/roles.md). Every change is written to the audit log with the key and
the member behind it.
