# REST API

Everything that the dashboard, the SDK and the command-line tool do goes through this API.
[The reference](../reference/rest-api.md) lists all operations; your server has an interactive version at `/docs`.

## Authentication

Send an API key with every request. The key also decides the organisation, so there is no way to name another one.

```bash
curl https://schemas.example.com/v1/me --header "authorization: Bearer $EVENTSCHEMA_API_KEY"
```

## Conventions

- Paths start with `/v1`. Within a version, changes only add things: clients should ignore fields they do not know.
- Schemas are named by id or by event. Encode the slash: `/v1/schemas/commerce%2Forder.created`.
- Lists answer `{ "data": […], "nextCursor": "…" }`. Pass `cursor` to get the next page; `null` means the end.
- Every response has an `x-request-id`, which is also in the logs. Send your own to follow a request.

## Errors

```json
{
  "error": {
    "code": "UNKNOWN_SCHEMA",
    "message": "No schema is registered for commerce/order.created",
    "details": null,
    "hint": "Check the name and the namespace.",
    "requestId": "0f0b6c1e-6a43-4a3e-9d0e-3a7c1a1f7a55"
  }
}
```

`code` is stable; `message` may change. [Errors](../reference/errors.md) lists all codes with their status.
Something in another organisation answers 404, exactly like something that does not exist.

## Many payloads

`POST /v1/validate/stream` takes one JSON payload per line and answers one result per line while it reads, so the
size of the stream does not matter:

```bash
curl "https://schemas.example.com/v1/validate/stream?event=order.created" \
  --header "authorization: Bearer $EVENTSCHEMA_API_KEY" \
  --header "content-type: application/x-ndjson" --data-binary @events.ndjson
```
