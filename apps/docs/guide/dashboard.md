# Dashboard

The server shows the dashboard at its root address. Sign in with an API key; its [role](../reference/roles.md) decides
what you can see and change. The key is kept for the browser tab only.

![Overview of the example shop: key figures, traffic, and what needs attention](../images/overview.png)

| Section            | What it is for                                                                   |
| ------------------ | -------------------------------------------------------------------------------- |
| Overview           | Key figures, activity, and what needs attention                                  |
| Schemas            | Search events; read fields, versions, source and history; register and deprecate |
| Compatibility      | Compare versions or a draft, and read past checks                                |
| Architecture       | The graph of services and events, with filters and a focus on one event          |
| Impact analysis    | Paste a proposed schema and see whom it affects                                  |
| Services           | What each service sends and receives, declared and observed                      |
| Governance         | Policies and versions that wait for approval                                     |
| Settings           | Organisation, members, API keys, environments and the audit log                  |

To look around with realistic data, fill a new organisation with the
[example shop](https://github.com/Ethdia27/Event-Schema/tree/main/examples/ecommerce).
